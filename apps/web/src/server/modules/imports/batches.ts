import "server-only";
import type { ImportRunRow } from "@vms/contracts";
import { auditService } from "../../core/audit";
import type { AuthContext } from "../../core/context";
import { Errors } from "../../core/errors";
import { col, sys, tx } from "../../core/mongo";
import { found } from "../../core/query";
import { financeService } from "../finance/finance.service";

/**
 * An import batch after the fact: what it left for review, and undoing it. Undo is a controlled
 * correction, not a delete: the trips and advances the batch created are withdrawn (soft-deleted,
 * so they leave the lists but stay on record), their finance postings are reversed through the
 * normal reversal (negated entries), default drivers the batch set are ended, and vehicles and
 * drivers it created are withdrawn when nothing else uses them. It is refused when anything was
 * done in VMS with those trips since (edits, fuel, advances, postings from elsewhere): those are
 * corrected on their own pages. Changes a batch made to records that existed before stay.
 */

export interface UndoPlan {
  reversible: boolean;
  reason: string | null;
  trips: number;
  advances: number;
  entries: number;
  /** Trips that were used in VMS since the import (the undo is refused while there are any). */
  blockers: string[];
  /** Rows of the batch that changed records which existed before (not undone). */
  keptChanges: number;
}

export interface ImportBatchDetail {
  id: string;
  dataset: string;
  fileName: string;
  sheetName: string | null;
  status: string;
  importedAt: string;
  importedBy: string | null;
  fileHash: string | null;
  period: { from: string; to: string } | null;
  counts: Record<string, number>;
  issues: ImportRunRow[];
  newRecords: { vehicles: string[]; drivers: string[]; customers: string[]; vendors: string[] } | null;
  reversedAt: string | null;
  reversedBy: string | null;
  reverseReason: string | null;
  undo: UndoPlan;
}

const UNDOABLE = new Set(["bookings", "indents"]);

async function plan(run: Record<string, unknown>): Promise<UndoPlan & { tripIds: string[] }> {
  const none = (reason: string): UndoPlan & { tripIds: string[] } => ({ reversible: false, reason, trips: 0, advances: 0, entries: 0, blockers: [], keptChanges: 0, tripIds: [] });
  if (run.reversedAt) return none("This import was already undone.");
  const dataset = String(run.dataset ?? run.sheet ?? "");
  if (!UNDOABLE.has(dataset))
    return none(dataset === "trucks" ? "A truck list sets regular drivers: change a driver on the vehicle instead." : "Fuel fills, expenses and rates are corrected on their own pages.");
  const id = String(run._id);
  const trips = await col("trips").find({ importBatchId: id, deletedAt: null }, { projection: { code: 1 } }).toArray();
  const tripIds = trips.map((t) => t._id as string);
  const [advances, entries] = await Promise.all([
    col("driver_advances").countDocuments({ importBatchId: id, deletedAt: null }),
    col("finance_entries").countDocuments({ importBatchId: id, status: "posted", reversesId: null, reversedById: null }),
  ]);
  const keptChanges = Number((run.counts as Record<string, number> | undefined)?.updated ?? 0);
  if (!trips.length && !advances) return { ...none("Nothing this import created is left to undo."), keptChanges };
  // Anything done in VMS with these trips since the import blocks the undo.
  const [edited, fuel, otherAdvances, otherEntries, settlements] = await Promise.all([
    col("audit_logs").distinct("entityId", { entityType: "trip", entityId: { $in: tripIds } }),
    col("fuel_transactions").distinct("tripId", { tripId: { $in: tripIds }, deletedAt: null }),
    col("driver_advances").distinct("tripId", { tripId: { $in: tripIds }, deletedAt: null, importBatchId: { $ne: id } }),
    col("finance_entries").distinct("tripId", { tripId: { $in: tripIds }, importBatchId: { $ne: id }, reversesId: null, status: { $ne: "rejected" } }),
    col("advance_settlements").distinct("advanceId", { advanceId: { $in: (await col("driver_advances").distinct("_id", { importBatchId: id })) as string[] } }),
  ]);
  const used = new Set([...edited, ...fuel, ...otherAdvances, ...otherEntries].map(String));
  const blockers = trips.filter((t) => used.has(t._id as string)).map((t) => `${t.code as string} was used in VMS after the import`);
  if (settlements.length) blockers.push(`${settlements.length} imported advance${settlements.length === 1 ? " has" : "s have"} settlements`);
  return { reversible: blockers.length === 0, reason: blockers.length ? "Some imported records were used in VMS since." : null, trips: trips.length, advances, entries, blockers, keptChanges, tripIds };
}

export async function batchDetail(actor: AuthContext, id: string): Promise<ImportBatchDetail> {
  if (actor.scope !== "tenant") throw Errors.forbidden();
  const run = found(await col("import_runs").findOne({ _id: id }), "Import");
  const p = await plan(run);
  const ids = [run.importedBy, run.reversedBy].filter((x): x is string => typeof x === "string");
  const users = ids.length ? await sys("users").find({ _id: { $in: ids } }, { projection: { name: 1 } }).toArray() : [];
  const name = (u: unknown) => (users.find((x) => x._id === u)?.name as string | undefined) ?? null;
  const { tripIds: _ignored, ...undo } = p;
  void _ignored;
  return {
    id: run._id,
    dataset: String(run.dataset ?? run.sheet),
    fileName: String(run.fileName),
    sheetName: (run.sheetName as string | undefined) ?? null,
    status: String(run.status ?? "success"),
    importedAt: (run.createdAt as Date).toISOString(),
    importedBy: name(run.importedBy),
    fileHash: (run.fileHash as string | undefined) ?? null,
    period: (run.period as ImportBatchDetail["period"] | undefined) ?? null,
    counts: (run.counts as Record<string, number> | undefined) ?? {},
    issues: (run.issues as ImportRunRow[] | undefined) ?? [],
    newRecords: (run.newRecords as ImportBatchDetail["newRecords"] | undefined) ?? null,
    reversedAt: (run.reversedAt as Date | undefined)?.toISOString() ?? null,
    reversedBy: name(run.reversedBy),
    reverseReason: (run.reverseReason as string | undefined) ?? null,
    undo,
  };
}

export async function reverseBatch(actor: AuthContext, id: string, reason: string): Promise<ImportBatchDetail> {
  if (actor.scope !== "tenant") throw Errors.forbidden();
  await tx(async () => {
    const run = found(await col("import_runs").findOne({ _id: id }), "Import");
    const p = await plan(run);
    if (!p.reversible) throw Errors.conflict([p.reason, ...p.blockers].filter(Boolean).join(" "));
    const now = new Date();
    const why = `Import undone: ${reason}`;

    // 1) Finance postings of the batch → reversed (negated entries), never deleted.
    const entries = await col("finance_entries").find({ importBatchId: id, status: "posted", reversesId: null, reversedById: null }, { projection: { version: 1 } }).toArray();
    for (const e of entries) await financeService.reverse(actor, e._id as string, { reason: why, version: Number(e.version ?? 1) });

    // 2) Advances and trips the batch created → withdrawn.
    await col("driver_advances").updateMany({ importBatchId: id, deletedAt: null }, { $set: { deletedAt: now, updatedBy: actor.userId, narration: why }, $inc: { version: 1 } });
    const trips = await col("trips").find({ _id: { $in: p.tripIds } }, { projection: { vehicleId: 1 } }).toArray();
    await col("trips").updateMany({ _id: { $in: p.tripIds } }, { $set: { deletedAt: now, underway: false, closeReason: why, updatedBy: actor.userId }, $inc: { version: 1 } });

    // 3) Default drivers the batch set → ended.
    await col("vehicle_driver_assignments").updateMany({ importBatchId: id, endsAt: null }, { $set: { endsAt: now, endedBy: actor.userId } });

    // 4) Vehicles and drivers the batch created → withdrawn when nothing else refers to them.
    for (const v of await col("vehicles").find({ importBatchId: id, deletedAt: null }, { projection: { _id: 1 } }).toArray()) {
      const inUse =
        (await col("trips").countDocuments({ vehicleId: v._id, deletedAt: null })) + (await col("vehicle_driver_assignments").countDocuments({ vehicleId: v._id, endsAt: null })) + (await col("fuel_transactions").countDocuments({ vehicleId: v._id }));
      if (!inUse) await col("vehicles").updateOne({ _id: v._id }, { $set: { deletedAt: now, updatedBy: actor.userId }, $inc: { version: 1 } });
    }
    for (const d of await col("drivers").find({ importBatchId: id, deletedAt: null }, { projection: { _id: 1 } }).toArray()) {
      const inUse =
        (await col("trips").countDocuments({ driverId: d._id, deletedAt: null })) +
        (await col("vehicle_driver_assignments").countDocuments({ driverId: d._id, endsAt: null })) +
        (await col("driver_advances").countDocuments({ driverId: d._id, deletedAt: null }));
      if (!inUse) await col("drivers").updateOne({ _id: d._id }, { $set: { deletedAt: now, updatedBy: actor.userId }, $inc: { version: 1 } });
    }

    // 5) Vehicles whose state came from the withdrawn trips follow their remaining trips.
    for (const vehicleId of new Set(trips.map((t) => t.vehicleId).filter((x): x is string => typeof x === "string"))) {
      const v = await col("vehicles").findOne({ _id: vehicleId }, { projection: { operationalStatus: 1 } });
      if (!v || v.operationalStatus === "maintenance") continue;
      const rest = await col("trips").find({ vehicleId, deletedAt: null, status: { $in: ["assigned", "dispatched", "running", "arrived"] } }, { projection: { underway: 1, status: 1 } }).toArray();
      const next = rest.some((t) => t.underway) ? "on_trip" : rest.some((t) => t.status === "assigned") ? "assigned" : "available";
      if (next !== v.operationalStatus) await col("vehicles").updateOne({ _id: vehicleId }, { $set: { operationalStatus: next }, $inc: { version: 1 } });
    }

    await col("import_runs").updateOne({ _id: id }, { $set: { status: "reversed", reversedAt: now, reversedBy: actor.userId, reverseReason: reason } });
    await auditService.record({ action: "data.import_reversed", entityType: "import", entityId: id, after: { reason, trips: p.trips, advances: p.advances, entries: entries.length } });
  });
  return batchDetail(actor, id);
}
