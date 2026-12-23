// Module "imports": the daily Excel feed (Today Booking, Indent sheet, truck list) uploaded in the app.
import "server-only";
import { type ImportResult, type ImportSheet, importInspectRequest, importRequest, importRunRequest } from "@vms/contracts";
import { todayIST, uuidv7 } from "@vms/domain";
import { auditService } from "../../core/audit";
import type { AuthContext } from "../../core/context";
import { Errors } from "../../core/errors";
import { col, dbNameFor, defineCollection, mongoClient, sys } from "../../core/mongo";
import { route } from "../../core/router";
import { SeedDb } from "../../seed/db";
import { importSheets } from "../../seed/excel-import";
import { backfillSyncLog } from "../../seed/sync-backfill";
import { ratesService } from "../rates/rates.service";
import { z } from "zod";
import { batchDetail, reverseBatch, UNDOABLE } from "./batches";
import { isDeskActor } from "./desk-import";
import { inspectWorkbook, runImport as runWizardImport, validationReport } from "./wizard";
import { HEAVY_THROTTLE } from "../../core/rate-limit";

/**
 * Upload → preview (nothing saved; every row's outcome is listed) → confirm (saved in one
 * transaction). The importer recognises rows it has seen before, so uploading the same day's
 * sheet again only adds what is new. Only tenant-wide users can import: a sheet can create
 * vendors, customers and vehicles for any fleet.
 */

defineCollection("import_runs", {
  policy: { kind: "tenant" },
  timestamps: true,
  defaults: () => ({ version: 1 }),
  indexes: [
    { key: { tenantId: 1, createdAt: -1 }, name: "import_runs_recent" },
    // One unfinished (part-saved) import per file and sheet: a second start must resume it instead.
    { key: { tenantId: 1, fileHash: 1, dataset: 1, sheetName: 1 }, name: "import_runs_running_uq", unique: true, partialFilterExpression: { status: "running" } },
  ],
});

const MAX_BYTES = 3 * 1024 * 1024;
const SHEET_KEY: Record<Exclude<ImportSheet, "rates">, "bookings" | "indents" | "trucks"> = { bookings: "bookings", indents: "indents", trucks: "trucks" };

async function runImport(actor: AuthContext, input: { sheet: ImportSheet; fileName: string; contentBase64: string; dryRun: boolean; customerId?: string; effectiveFrom?: string }): Promise<ImportResult> {
  if (actor.scope !== "tenant" || !actor.tenantId) throw Errors.forbidden();
  const buffer = Buffer.from(input.contentBase64, "base64");
  if (!buffer.length) throw Errors.validation([{ path: "contentBase64", message: "The file is empty" }]);
  if (buffer.length > MAX_BYTES) throw Errors.validation([{ path: "contentBase64", message: "The file is larger than 3 MB" }]);
  if (buffer.subarray(0, 2).toString("latin1") !== "PK") throw Errors.validation([{ path: "fileName", message: "Upload the Excel file itself (.xlsx). Older .xls and CSV files are not supported." }]);

  if (input.sheet === "rates") {
    if (!actor.permissions.has("rate.manage" as never)) throw Errors.forbidden();
    const today = todayIST();
    const rows = await ratesService.importSheet(actor, buffer, { dryRun: input.dryRun, customerId: input.customerId ?? null, effectiveFrom: input.effectiveFrom ?? `${today.slice(0, 8)}01` });
    const counts = { created: 0, updated: 0, unchanged: 0, skipped: 0, changed: 0, conflict: 0, review: 0 };
    for (const r of rows) counts[r.outcome]++;
    if (!input.dryRun && counts.created + counts.updated > 0) {
      const id = uuidv7();
      await col("import_runs").insertOne({ _id: id, id, tenantId: actor.tenantId, sheet: input.sheet, fileName: input.fileName, counts, importedBy: actor.userId });
    }
    return { sheet: input.sheet, fileName: input.fileName, dryRun: input.dryRun, referenceDate: today, counts, rows };
  }

  const client = await mongoClient();
  const db = new SeedDb(client, client.db(dbNameFor("live")));
  let report;
  try {
    // One-step upload kept for scripts and older clients: creates missing records (like the first load)
    // and never applies changes to rows imported before. The app uses the wizard below.
    report = await importSheets(db, actor.tenantId, { [SHEET_KEY[input.sheet]]: buffer }, { actorId: actor.userId, dryRun: input.dryRun, allowNew: true, applyChanges: false });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (/header row|no sheets|Excel|zip|end of central directory/i.test(message)) throw Errors.validation([{ path: "fileName", message }]);
    throw err;
  }
  const counts = { created: 0, updated: 0, unchanged: 0, skipped: 0, changed: 0, conflict: 0, review: 0 };
  for (const r of report.rows) counts[r.outcome]++;
  if (!input.dryRun && counts.created + counts.updated > 0) {
    await backfillSyncLog(db, actor.tenantId, db.now);
    const id = uuidv7();
    await col("import_runs").insertOne({ _id: id, id, tenantId: actor.tenantId, sheet: input.sheet, fileName: input.fileName, counts, trips: report.trips, advances: report.advances, importedBy: actor.userId });
    await auditService.record({ action: "data.imported", entityType: "import", entityId: id, after: { sheet: input.sheet, fileName: input.fileName, counts } });
  }
  return { sheet: input.sheet, fileName: input.fileName, dryRun: input.dryRun, referenceDate: report.referenceDate, counts, rows: report.rows };
}

route({
  method: "POST",
  path: "/imports",
  throttle: HEAVY_THROTTLE,
  access: { permissions: ["data.import"] },
  status: 200,
  bodyLimit: 4_500_000,
  body: importRequest,
  handler: ({ auth, body }) => runImport(auth!, body),
});

// ── the import wizard (inspect → validate → commit) ──
route({
  method: "POST",
  path: "/imports/inspect",
  throttle: HEAVY_THROTTLE,
  access: { permissions: ["data.import"] },
  status: 200,
  bodyLimit: 4_500_000,
  body: importInspectRequest,
  handler: ({ auth, body }) => inspectWorkbook(auth!, body),
});

route({
  method: "POST",
  path: "/imports/run",
  throttle: HEAVY_THROTTLE,
  access: { permissions: ["data.import"] },
  status: 200,
  bodyLimit: 4_500_000,
  body: importRunRequest,
  handler: ({ auth, body }) => runWizardImport(auth!, body),
});

route({
  method: "POST",
  path: "/imports/report",
  throttle: HEAVY_THROTTLE,
  access: { permissions: ["data.import"] },
  status: 200,
  bodyLimit: 4_500_000,
  body: importRunRequest,
  handler: async ({ auth, body }) => {
    const file = await validationReport(auth!, body);
    return new Response(new Uint8Array(file.buffer), {
      headers: {
        "content-type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "content-disposition": `attachment; filename="${encodeURIComponent(file.name)}"`,
      },
    });
  },
});

route({
  method: "GET",
  path: "/imports",
  access: { permissions: ["data.import"] },
  handler: async ({ auth }) => {
    // A desk login sees only the imports it ran itself (it has no scoped access to the history).
    const desk = isDeskActor(auth!);
    const runs = await (desk ? sys("import_runs") : col("import_runs")).find(desk ? { tenantId: auth!.tenantId, importedBy: auth!.userId } : {}, { sort: { createdAt: -1 }, limit: 30, projection: { results: 0, params: 0 } }).toArray();
    const users = await sys("users").find({ _id: { $in: [...new Set(runs.map((r) => r.importedBy as string))] } }, { projection: { name: 1 } }).toArray().catch(() => []);
    const name = new Map(users.map((u) => [u._id, u.name as string]));
    return {
      items: runs.map((r) => ({
        id: r._id,
        sheet: r.sheet,
        dataset: (r.dataset ?? r.sheet) as string,
        sheetName: (r.sheetName as string | undefined) ?? null,
        fileName: r.fileName,
        status: (r.status as string | undefined) ?? "success",
        counts: r.counts,
        message: (r.message as string | undefined) ?? null,
        importedBy: name.get(r.importedBy as string) ?? null,
        importedAt: (r.createdAt as Date).toISOString(),
        fileHash: (r.fileHash as string | undefined) ?? null,
        period: (r.period as { from: string; to: string } | undefined) ?? null,
        openIssues: ((r.issues as unknown[] | undefined) ?? []).length,
        // Exact check (nothing used in VMS since) on the batch page; here: could there be anything to undo.
        reversible: !desk && UNDOABLE.has(String(r.dataset ?? r.sheet)) && !r.reversedAt && (r.status === "running" || Number((r.counts as Record<string, number> | undefined)?.created ?? 0) > 0),
        reversedAt: (r.reversedAt as Date | undefined)?.toISOString() ?? null,
        reversedBy: null,
      })),
    };
  },
});

// ── one import batch: what it left for review, and undoing it ──
route({
  method: "GET",
  path: "/imports/:id",
  access: { permissions: ["data.import"] },
  uuidParams: ["id"],
  handler: ({ auth, params }) => batchDetail(auth!, params.id!),
});

route({
  method: "POST",
  path: "/imports/:id/reverse",
  throttle: HEAVY_THROTTLE,
  access: { permissions: ["data.import"] },
  uuidParams: ["id"],
  status: 200,
  body: z.object({ reason: z.string().trim().min(3, "Say why the import is undone").max(200), confirm: z.literal(true) }),
  handler: ({ auth, params, body }) => reverseBatch(auth!, params.id!, body.reason),
});
