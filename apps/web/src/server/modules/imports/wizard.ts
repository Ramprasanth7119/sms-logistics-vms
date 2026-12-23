import "server-only";
import { createHash } from "node:crypto";
import {
  IMPORT_DATASET_DEFS,
  importDefsFor,
  withoutMoney,
  type ImportDataset,
  type ImportDatasetDef,
  type ImportInspectRequest,
  type ImportInspectResult,
  type ImportRunRequest,
  type ImportRunResult,
  type ImportRunRow,
  type ImportSheetPreview,
} from "@vms/contracts";
import { todayIST, uuidv7 } from "@vms/domain";
import ExcelJS from "exceljs";
import { auditService } from "../../core/audit";
import type { AuthContext } from "../../core/context";
import { AppError, Errors } from "../../core/errors";
import { col, dbNameFor, defineCollection, isUniqueViolation, mongoClient, sys } from "../../core/mongo";
import { SeedDb } from "../../seed/db";
import { importSheets } from "../../seed/excel-import";
import { backfillSyncLog } from "../../seed/sync-backfill";
import { financeService } from "../finance/finance.service";
import { fuelService } from "../fuel/fuel.service";
import { ratesService } from "../rates/rates.service";
import { type Cell, cellText, DUP_KEY, day, norm, num, plain, readSheet, reg, type SheetData, stableId, suggest, time } from "./sheet-tools";
import { assertSafeWorkbook } from "../../infra/zip-guard";
import { assertDeskDataset, customerKey, deskClientProblem, deskRow, deskSheetPreview, isDeskActor, moneyColumns } from "./desk-import";

/**
 * The Excel import wizard. Every step receives the workbook again (it is never stored):
 *   inspect  → sheets, header row, columns, sample rows and a suggested data type + mapping
 *   validate → the reviewed mapping applied and every row checked by the real importer in
 *              preview mode (nothing written): new / update / already in VMS / invalid / duplicate
 *   commit   → only after confirmation; the selected rows are saved and the attempt is logged
 * Bookings, indents and trucks reuse the sheet importer (one transaction; rows seen before are
 * recognised). Fuel and expenses go row by row through the fuel and finance services, each row
 * keyed so a retry never saves it twice. Their commit is saved in parts of at most PART_BUDGET_MS
 * (Vercel ends a request at 60 s): the import is logged as "running" first, each part records its
 * rows, and the browser sends the file again with the run id until it is done. A run left part-way
 * (browser closed) is offered for resume when the same file is uploaded, or undone (fuel) from
 * Import history.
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
/** Time one request spends saving fuel or expense rows before it answers "running". */
const PART_BUDGET_MS = 40_000;
/** A part holds its run this long; a part that died is taken over after it. */
const LEASE_MS = 90_000;
/** Rows looked up together and recorded on the run together. */
const GROUP = 50;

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
  assertSafeWorkbook(buffer);
  const wb = new ExcelJS.Workbook();
  try {
    await wb.xlsx.load(buffer as unknown as ArrayBuffer);
  } catch {
    throw Errors.validation([{ path: "fileName", message: "The workbook could not be read. Open it in Excel, save it again as .xlsx and retry." }]);
  }
  return { wb, size: buffer.length };
}

/** Import history and saved mappings: a desk login has no scoped access to them, so it uses the system view, always limited to its own tenant. */
const runsOf = (actor: AuthContext) => (isDeskActor(actor) ? sys("import_runs") : col("import_runs"));
const mappingsOf = (actor: AuthContext) => (isDeskActor(actor) ? sys("import_mappings") : col("import_mappings"));

export async function inspectWorkbook(actor: AuthContext, req: ImportInspectRequest): Promise<ImportInspectResult> {
  if ((actor.scope !== "tenant" && actor.scope !== "desk") || !actor.tenantId) throw Errors.forbidden();
  const { wb, size } = await loadWorkbook(req);
  const sheets: ImportSheetPreview[] = [];
  const saved = new Map((await mappingsOf(actor).find({ tenantId: actor.tenantId }).toArray()).map((m) => [m.signature as string, m]));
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
  return { fileName: req.fileName, sizeBytes: size, sheets: isDeskActor(actor) ? sheets.map(deskSheetPreview) : sheets };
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
  if (isDeskActor(actor)) assertDeskDataset(dataset);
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

export async function runImport(actor: AuthContext, input: ImportRunRequest): Promise<ImportRunResult> {
  const started = Date.now();
  if ((actor.scope !== "tenant" && actor.scope !== "desk") || !actor.tenantId) throw Errors.forbidden();
  needs(actor, input.dataset);
  const desk = isDeskActor(actor);
  if (desk && input.runId) throw Errors.forbidden();
  if (input.mode === "commit" && input.confirm !== true) throw Errors.validation([{ path: "confirm", message: "Confirm the import first." }]);
  // A resumed import runs on the rows, mapping and options it started with.
  const resumed = input.runId ? await resumable(input) : null;
  let req: ImportRunRequest = resumed ? { ...input, ...(resumed.params as Partial<ImportRunRequest>) } : input;
  // A desk never maps money columns, never creates drivers, trucks or clients, never applies changes to older trips.
  if (desk) req = { ...req, mapping: withoutMoney(req.mapping), allowNew: false, applyChanges: false };
  const def = desk ? importDefsFor(true).find((d) => d.key === req.dataset)! : defOf(req.dataset);
  const { wb } = await loadWorkbook(req);
  const ws = wb.getWorksheet(req.sheetName);
  if (!ws) throw Errors.validation([{ path: "sheetName", message: `The workbook has no sheet "${req.sheetName}".` }]);
  const fileHash = sha256(Buffer.from(req.contentBase64, "base64"));
  if (resumed && resumed.fileHash !== fileHash) throw Errors.conflict("This is not the file the import started with. Upload the same file to resume it.");
  const [before, open] = await Promise.all([
    runsOf(actor).findOne({ tenantId: actor.tenantId, fileHash, dataset: req.dataset, sheetName: req.sheetName, status: { $in: ["success", "partial"] } }, { sort: { createdAt: -1 }, projection: { results: 0 } }),
    resumed ? null : runsOf(actor).findOne({ tenantId: actor.tenantId, fileHash, dataset: req.dataset, sheetName: req.sheetName, status: "running" }, { projection: { createdAt: 1, cursor: 1, total: 1 } }),
  ]);
  const beforeBy = before ? await sys("users").findOne({ _id: before.importedBy as string }, { projection: { name: 1 } }) : null;
  const batchId = resumed ? String(resumed._id) : uuidv7();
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
    progress: null,
    unfinished: open ? { runId: String(open._id), at: (open.createdAt as Date).toISOString(), done: Number(open.cursor ?? 0), total: Number(open.total ?? 0) } : null,
  };
  if (open && req.mode === "commit") throw Errors.conflict("An earlier import of this file stopped part-way. Resume it, or undo it under Import history, before importing the file again.");

  // The rate card has its own layout (header found by its columns).
  if (!def.mappable) {
    const today = todayIST();
    const buffer = Buffer.from(req.contentBase64, "base64");
    const out = await ratesService.importSheet(actor, buffer, { dryRun: req.mode === "validate", customerId: req.customerId ?? null, effectiveFrom: req.effectiveFrom ?? `${today.slice(0, 8)}01` });
    const rows: ImportRunRow[] = out.map((r) => ({ row: r.row, outcome: r.outcome === "skipped" ? "invalid" : r.outcome, message: r.message }));
    return finish(actor, req, { ...base, rows }, null, batchId);
  }

  const data = readSheet(ws);
  if (!data) throw Errors.validation([{ path: "sheetName", message: "No header row found in this sheet." }]);
  const mapping = Object.fromEntries(Object.entries(req.mapping).filter(([k, i]) => def.fields.some((x) => x.key === k) && i < data.headers.length));
  const missingRequired = def.fields.filter((x) => (x.required || (desk && x.key === "consignor")) && !(x.key in mapping)).map((x) => x.label);
  const mappedCols = new Set(Object.values(mapping));
  const hiddenCols = desk ? moneyColumns(data.headers) : new Set<number>();
  const ignoredColumns = data.headers.map((h, i) => (!mappedCols.has(i) && h && !hiddenCols.has(i) ? h : null)).filter((x): x is string => !!x);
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

  // A desk: only rows of its own clients (the importer's own customer lookup: trimmed name, any case).
  if (desk && ready.length) {
    const customers = await sys("customers").find({ tenantId: actor.tenantId, deletedAt: null }, { projection: { name: 1 } }).toArray();
    const byName = new Map(customers.map((c) => [customerKey(String(c.name)), String(c._id)]));
    for (const r of [...ready]) {
      const why = deskClientProblem(r.t.consignor ?? "", byName, actor);
      if (!why) continue;
      results.set(r.row, { row: r.row, outcome: "invalid", message: why });
      ready.splice(ready.indexOf(r), 1);
    }
  }

  const dryRun = req.mode === "validate";
  if (!dryRun && (def.key === "fuel" || def.key === "expenses")) {
    return commitInParts(actor, req, { ...base, missingRequired, ignoredColumns }, { data, mapping, ready, early: [...results.values()], resumed, batchId, deadline: started + PART_BUDGET_MS });
  }
  let message: string | null = null;
  let period: ImportRunResult["period"] = null;
  let newRecords = base.newRecords;
  try {
    if (def.key === "fuel") for (const x of await fuelRows(actor, ready, { dryRun })) results.set(x.row, x);
    else if (def.key === "expenses") for (const x of await expenseRows(actor, ready, { dryRun }, req.vendorId)) results.set(x.row, x);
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
          keepAmounts: desk,
          ...(desk ? { onlyCustomers: actor.customerIds } : {}),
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
      if (!dryRun && desk && actor.externalCustomerIds?.length) {
        // The desk's own 3PL clients: their trips carry the 3PL mark, as when the desk adds a trip by hand.
        await sys("trips").updateMany({ tenantId: actor.tenantId, importBatchId: batchId, customerId: { $in: actor.externalCustomerIds } }, { $set: { thirdParty: true } });
      }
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
  if (!desk && req.mode === "commit" && !ordered.some((x) => x.outcome === "failed")) await rememberMapping(actor, req, data, mapping);
  return finish(actor, req, { ...base, missingRequired, ignoredColumns, rows: desk ? ordered.map(deskRow) : ordered, period, newRecords }, message && desk ? deskRow({ row: 0, outcome: "invalid", message }).message : message, batchId);
}

/** Offer this mapping the next time a sheet with the same columns is uploaded. */
async function rememberMapping(actor: AuthContext, req: ImportRunRequest, data: SheetData, mapping: Record<string, number>) {
  const signature = headerSignature(data.headers);
  await col("import_mappings").updateOne(
    { _id: `${actor.tenantId}:${signature}` },
    { $set: { tenantId: actor.tenantId, signature, dataset: req.dataset, mapping, headers: data.headers, updatedBy: actor.userId }, $setOnInsert: { id: `${actor.tenantId}:${signature}` } },
    { upsert: true },
  );
}

function emptyCounts(): ImportRunResult["counts"] {
  return { total: 0, valid: 0, invalid: 0, duplicate: 0, created: 0, updated: 0, unchanged: 0, failed: 0, changed: 0, conflict: 0, review: 0 };
}

function tally(rows: ImportRunRow[]): { counts: ImportRunResult["counts"]; status: "success" | "partial" | "failed" } {
  const counts = emptyCounts();
  for (const x of rows) {
    counts.total++;
    if (x.outcome === "invalid") counts.invalid++;
    else if (x.outcome === "duplicate") counts.duplicate++;
    else if (x.outcome === "failed") counts.failed++;
    else counts[x.outcome]++;
  }
  counts.valid = counts.total - counts.invalid - counts.duplicate;
  const saved = counts.created + counts.updated;
  return { counts, status: counts.failed && !saved ? "failed" : counts.failed ? "partial" : "success" };
}

/** Rows not applied, kept for the review list (conflicts, unknown records, changes not applied). */
const issuesOf = (rows: ImportRunRow[]) => rows.filter((x) => x.outcome === "conflict" || x.outcome === "review" || x.outcome === "changed").slice(0, 500);

async function finish(actor: AuthContext, req: ImportRunRequest, r: Omit<ImportRunResult, "counts" | "status" | "message">, message: string | null, batchId: string): Promise<ImportRunResult> {
  const { counts, status } = tally(r.rows);
  if (req.mode === "validate") return { ...r, counts, status: "preview", message };
  const id = batchId;
  await runsOf(actor).insertOne({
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
    issues: issuesOf(r.rows),
    newRecords: r.newRecords,
    options: { allowNew: !!req.allowNew, applyChanges: !!req.applyChanges },
    importedBy: actor.userId,
  });
  await auditService.record({ action: status === "failed" ? "data.import_failed" : "data.imported", entityType: "import", entityId: id, after: { dataset: req.dataset, fileName: req.fileName, sheet: req.sheetName, status, counts } });
  return { ...r, runId: id, counts, status, message };
}

// ── fuel and expenses: saved in parts ──

type RunDoc = Record<string, unknown> & { _id: string };

/** The run an import resumes: this tenant's, still running, same data type and sheet. */
async function resumable(req: ImportRunRequest): Promise<RunDoc> {
  const run = (await col("import_runs").findOne({ _id: req.runId! }, { projection: { results: 0 } })) as RunDoc | null;
  if (!run) throw Errors.notFound("Import");
  if (run.dataset !== req.dataset || run.sheetName !== req.sheetName) throw Errors.conflict("This is not the sheet the import started with.");
  if (run.status !== "running") throw Errors.conflict(run.status === "reversed" ? "This import was undone." : "This import has already finished. Open it under Import history.");
  return run;
}

interface PartInput {
  data: SheetData;
  mapping: Record<string, number>;
  /** Rows to save, in file order (the same on every part: the file and selection do not change). */
  ready: Row[];
  /** Rows already decided before saving (invalid, duplicate in the file). */
  early: ImportRunRow[];
  resumed: RunDoc | null;
  batchId: string;
  deadline: number;
}

async function commitInParts(actor: AuthContext, req: ImportRunRequest, base: Omit<ImportRunResult, "counts" | "rows" | "status" | "message">, p: PartInput): Promise<ImportRunResult> {
  const now = Date.now();
  let lease = new Date(now + LEASE_MS);
  let run: RunDoc;
  if (p.resumed) {
    // Take the run unless another part holds it (a second tab, or a request still running).
    const free = { $or: [{ leaseUntil: null }, { leaseUntil: { $lt: new Date(now) } }] };
    const got = await col("import_runs").updateOne({ _id: p.resumed._id, status: "running", ...free }, { $set: { leaseUntil: lease } });
    if (!got.matchedCount) throw Errors.conflict("This import is being saved in another tab or by someone else. Wait a minute, then try again.");
    run = p.resumed;
  } else {
    run = {
      _id: p.batchId,
      tenantId: actor.tenantId,
      sheet: req.dataset,
      dataset: req.dataset,
      sheetName: req.sheetName,
      fileName: req.fileName,
      fileHash: base.fileHash,
      period: null,
      status: "running",
      // What a resume needs to rebuild exactly the same rows from the same file.
      params: { mapping: p.mapping, rows: req.rows, vendorId: req.vendorId, allowNew: req.allowNew, applyChanges: req.applyChanges },
      cursor: 0,
      total: p.ready.length,
      results: p.early,
      counts: emptyCounts(),
      message: null,
      issues: [],
      newRecords: base.newRecords,
      options: { allowNew: !!req.allowNew, applyChanges: !!req.applyChanges },
      importedBy: actor.userId,
      leaseUntil: lease,
    };
    run.id = run._id;
    try {
      await col("import_runs").insertOne(run);
    } catch (err) {
      // import_runs_running_uq: the same file was started at the same moment in another tab.
      if (isUniqueViolation(err)) throw Errors.conflict("This file is already being imported. Wait a minute, then upload it again to resume.");
      throw err;
    }
  }
  const id = run._id;
  let cursor = Number(run.cursor ?? 0);
  const todo = p.ready.slice(cursor);
  // Each group is recorded on the run while this part still holds it (a part that lost its lease stops).
  const flush = async (out: ImportRunRow[], used: number) => {
    const next = new Date(Date.now() + LEASE_MS);
    const res = await col("import_runs").updateOne({ _id: id, status: "running", leaseUntil: lease, cursor }, { $push: { results: { $each: out } }, $inc: { cursor: used }, $set: { leaseUntil: next } } as never);
    if (!res.matchedCount) throw Errors.conflict("This import was taken over by another tab. Its rows are not saved twice.");
    lease = next;
    cursor += used;
  };
  const part = { dryRun: false, batchId: id, deadline: p.deadline, flush };
  if (req.dataset === "fuel") await fuelRows(actor, todo, part);
  else await expenseRows(actor, todo, part, req.vendorId);

  const done = (await col("import_runs").findOne({ _id: id }, { projection: { results: 1, cursor: 1, total: 1 } }))!;
  const rows = ((done.results as ImportRunRow[] | undefined) ?? []).slice().sort((a, b) => a.row - b.row);
  const { counts, status } = tally(rows);
  if (cursor < p.ready.length) {
    await col("import_runs").updateOne({ _id: id, leaseUntil: lease }, { $set: { leaseUntil: null, counts } });
    return { ...base, runId: id, rows: [], counts, status: "running", progress: { done: cursor, total: p.ready.length }, message: null, unfinished: null };
  }
  await col("import_runs").updateOne({ _id: id, leaseUntil: lease }, { $set: { status, counts, issues: issuesOf(rows), leaseUntil: null, finishedAt: new Date() } });
  if (!counts.failed) await rememberMapping(actor, req, p.data, p.mapping);
  await auditService.record({ action: status === "failed" ? "data.import_failed" : "data.imported", entityType: "import", entityId: id, after: { dataset: req.dataset, fileName: req.fileName, sheet: req.sheetName, status, counts } });
  return { ...base, runId: id, rows, counts, status, progress: { done: cursor, total: p.ready.length }, message: null, unfinished: null };
}

/** How a fuel or expense step runs: a preview, or a commit part with its deadline and recorder. */
interface Part {
  dryRun: boolean;
  batchId?: string;
  deadline?: number;
  flush?: (out: ImportRunRow[], used: number) => Promise<void>;
}

/** Rows in groups: each group gets one outcome per row, then is recorded; stops at the deadline. */
async function inGroups(rows: Row[], part: Part, step: (group: Row[]) => Promise<ImportRunRow[]>): Promise<ImportRunRow[]> {
  const all: ImportRunRow[] = [];
  for (let i = 0; i < rows.length; i += GROUP) {
    if (i > 0 && part.deadline !== undefined && Date.now() >= part.deadline) break; // every part saves at least one group
    const group = rows.slice(i, i + GROUP);
    const out = await step(group);
    all.push(...out);
    await part.flush?.(out, group.length);
  }
  return all;
}

// ── fuel fills ──

async function fuelRows(actor: AuthContext, rows: Row[], part: Part): Promise<ImportRunRow[]> {
  const vehicles = await col("vehicles").find({ deletedAt: null }, { projection: { registrationNumber: 1 } }).toArray();
  const byReg = new Map(vehicles.map((v) => [reg(String(v.registrationNumber)), String(v._id)]));
  const H3 = 3 * 3_600_000;
  return inGroups(rows, part, async (group) => {
    const out: ImportRunRow[] = [];
    const checked: { r: Row; vehicleId: string; d: string; litres: number; total: number | null; price: number | null; odo: number | null; filledAt: Date; id: string; summary: string }[] = [];
    for (const r of group) {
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
      // Keyed by the import too: a resend of the same batch finds its fill, while the same file imported
      // again after an undo gets new records (fills already in VMS are caught by bill and time below).
      const id = stableId(`fuel|${actor.tenantId}|${part.batchId ?? "preview"}|${vehicleId}|${iso(filledAt)}|${litres}|${r.t.billno ?? ""}`);
      checked.push({ r, vehicleId, d, litres, total, price, odo, filledAt, id, summary: `${litres} L · ${r.t.vehicle} · ${d}` });
    }
    // What VMS already has for the whole group, in three queries instead of three per row.
    const times = checked.map((c) => c.filledAt.getTime());
    const bills = [...new Set(checked.map((c) => c.r.t.billno).filter((b): b is string => !!b))];
    const [sameId, sameBill, nearby] = checked.length
      ? await Promise.all([
          col("fuel_transactions").find({ _id: { $in: checked.map((c) => c.id) } }, { projection: { importBatchId: 1 } }).toArray(),
          bills.length ? col("fuel_transactions").find({ billNumber: { $in: bills }, deletedAt: null, status: { $ne: "rejected" } }, { projection: { billNumber: 1 } }).toArray() : [],
          col("fuel_transactions")
            .find(
              { vehicleId: { $in: [...new Set(checked.map((c) => c.vehicleId))] }, deletedAt: null, status: { $ne: "rejected" }, filledAt: { $gte: new Date(Math.min(...times) - H3), $lte: new Date(Math.max(...times) + H3) } },
              { projection: { vehicleId: 1, filledAt: 1, litres: 1 } },
            )
            .toArray(),
        ])
      : [[], [], []];
    const byId = new Map(sameId.map((f) => [f._id as string, f]));
    const billsOnFile = new Set(sameBill.map((f) => String(f.billNumber)));
    const fills = nearby.map((f) => ({ vehicleId: f.vehicleId as string, at: (f.filledAt as Date).getTime(), litres: Number(f.litres) }));
    // The same truck, within 3 hours, litres within 1 L: the same fill entered elsewhere.
    const twin = (c: (typeof checked)[number]) => fills.some((f) => f.vehicleId === c.vehicleId && Math.abs(f.at - c.filledAt.getTime()) <= H3 && Math.abs(f.litres - c.litres) <= 1);
    for (const c of checked) {
      const own = byId.get(c.id);
      // Saved by this very import in a part that stopped before recording it.
      if (own && part.batchId && own.importBatchId === part.batchId) {
        out.push({ row: c.r.row, outcome: "created", message: `Saved: ${c.summary}` });
        continue;
      }
      if (own || (c.r.t.billno && billsOnFile.has(c.r.t.billno)) || twin(c)) {
        out.push({ row: c.r.row, outcome: "unchanged", message: `Already in VMS: ${c.summary}` });
        continue;
      }
      // Later rows of the file see this fill like one already in VMS.
      const taken = () => {
        fills.push({ vehicleId: c.vehicleId, at: c.filledAt.getTime(), litres: c.litres });
        if (c.r.t.billno) billsOnFile.add(c.r.t.billno);
      };
      if (part.dryRun) {
        taken();
        out.push({ row: c.r.row, outcome: "created", message: `New fill: ${c.summary}` });
        continue;
      }
      try {
        await fuelService.create(
          actor,
          {
            id: c.id,
            vehicleId: c.vehicleId,
            filledAt: iso(c.filledAt),
            litres: c.litres.toFixed(2),
            pricePerLitre: c.price !== null ? c.price.toFixed(2) : c.total !== null ? (c.total / c.litres).toFixed(2) : null,
            totalCost: c.total !== null ? c.total.toFixed(2) : null,
            odometerKm: c.odo !== null ? c.odo.toFixed(1) : null,
            billNumber: c.r.t.billno || null,
            stationName: c.r.t.station || null,
          } as never,
          { importBatchId: part.batchId },
        );
        taken();
        out.push({ row: c.r.row, outcome: "created", message: `Saved: ${c.summary}` });
      } catch (err) {
        const e = err instanceof AppError ? err : null;
        out.push({ row: c.r.row, outcome: e?.status === 409 ? "unchanged" : "failed", message: e ? (e.errors?.[0]?.message ?? e.detail ?? e.message) : String(err) });
      }
    }
    return out.sort((x, y) => x.row - y.row);
  });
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

async function expenseRows(actor: AuthContext, rows: Row[], part: Part, vendorId: string | undefined): Promise<ImportRunRow[]> {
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
  return inGroups(rows, part, async (group) => {
    const out: ImportRunRow[] = [];
    const keyOf = (r: Row) => {
      const d = day(r.v.date);
      const amount = num(r.t.amount!);
      const cat = matchCategory(r.t.category!);
      const vehicle = r.t.vehicle ? byReg.get(reg(r.t.vehicle)) : undefined;
      return d && amount !== null && cat ? `${actor.tenantId}:expense:${createHash("sha256").update(["expense", d, vehicle?.id ?? "", cat.code, amount.toFixed(2), r.t.description ?? "", r.t.reference ?? ""].join("|")).digest("hex")}` : null;
    };
    const keyIds = group.map(keyOf).filter((k): k is string => !!k);
    const imported = new Map((keyIds.length ? await col("import_keys").find({ _id: { $in: keyIds } }, { projection: { importBatchId: 1 } }).toArray() : []).map((k) => [k._id as string, k]));
    for (const r of group) {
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
      const keyId = keyOf(r)!;
      const summary = `${cat.name} ₹${amount.toLocaleString("en-IN")}${r.t.vehicle ? ` · ${r.t.vehicle}` : ""} · ${d}`;
      const known = imported.get(keyId);
      if (known) {
        // Saved by this very import in a part that stopped before recording it.
        const mine = part.batchId && known.importBatchId === part.batchId;
        out.push({ row: r.row, outcome: mine ? "created" : "unchanged", message: `${mine ? "Saved" : "Already imported"}: ${summary}` });
        continue;
      }
      imported.set(keyId, { _id: keyId });
      if (part.dryRun) {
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
        await col("import_keys").insertOne({ _id: keyId, id: keyId, tenantId: actor.tenantId, dataset: "expenses", entityId: entry.id, importBatchId: part.batchId ?? null });
        out.push({ row: r.row, outcome: "created", message: `${posted ? "Posted" : "Sent for approval"}: ${summary}` });
      } catch (err) {
        const e = err instanceof AppError ? err : null;
        out.push({ row: r.row, outcome: "failed", message: e ? (e.errors?.[0]?.message ?? e.detail ?? e.message) : String(err) });
      }
    }
    return out;
  });
}

// ── validation report ──

/** Rows that will not be imported (invalid, duplicate, failed) with the reason, plus the original values. */
export async function validationReport(actor: AuthContext, req: ImportRunRequest): Promise<{ name: string; buffer: Buffer }> {
  const result = await runImport(actor, { ...req, mode: "validate" });
  const hiddenCols = isDeskActor(actor) ? moneyColumns((await headersOf(req))) : new Set<number>();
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
  const headers = (data?.headers ?? []).map((h, i) => (hiddenCols.has(i) ? "" : h));
  sheet.addRow(["Row", "Result", "Reason", ...headers]);
  sheet.getRow(1).font = { bold: true };
  const cellsOf = new Map((data?.rows ?? []).map((r) => [r.row, r.cells]));
  const label = { invalid: "Invalid", duplicate: "Duplicate", failed: "Failed" } as Record<string, string>;
  for (const r of result.rows.filter((x) => x.outcome in label)) sheet.addRow([r.row, label[r.outcome], r.message, ...headers.map((_, i) => (hiddenCols.has(i) ? "" : cellText(cellsOf.get(r.row)?.[i] ?? null)))]);
  sheet.getColumn(3).width = 60;
  sheet.views = [{ state: "frozen", ySplit: 1 }];
  const base = req.fileName.replace(/\.(xlsx|xlsm|xls)$/i, "");
  return { name: `${base} - validation report.xlsx`, buffer: Buffer.from(await out.xlsx.writeBuffer()) };
}

async function headersOf(req: ImportRunRequest): Promise<string[]> {
  const { wb } = await loadWorkbook(req);
  const ws = wb.getWorksheet(req.sheetName);
  return (ws ? readSheet(ws)?.headers : null) ?? [];
}
