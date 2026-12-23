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
 * A fuel batch is undone the same way: its fills are withdrawn and their postings reversed, unless a
 * fill was edited, approved or rejected since. Everything happens in one transaction with bulk
 * writes, so a large batch is undone completely or not at all, and never reversed twice.
 */

export interface UndoPlan {
  reversible: boolean;
  reason: string | null;
  trips: number;
  advances: number;
  entries: number;
  /** Fuel fills the batch created (fuel imports). */
  fills: number;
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

export const UNDOABLE = new Set(["bookings", "indents", "fuel"]);

type Plan = UndoPlan & { tripIds: string[]; fillIds: string[]; entryIds: string[] };

async function plan(run: Record<string, unknown>): Promise<Plan> {
  const none = (reason: string): Plan => ({ reversible: false, reason, trips: 0, advances: 0, entries: 0, fills: 0, blockers: [], keptChanges: 0, tripIds: [], fillIds: [], entryIds: [] });
  if (run.reversedAt) return none("This import was already undone.");
  const dataset = String(run.dataset ?? run.sheet ?? "");
  if (!UNDOABLE.has(dataset))
    return none(dataset === "trucks" ? "A truck list sets regular drivers: change a driver on the vehicle instead." : "Expenses and rates are corrected on their own pages.");
  if (run.status === "running" && run.leaseUntil instanceof Date && run.leaseUntil.getTime() > Date.now()) return none("This import is still being saved. Wait until it finishes, then undo it.");
  const id = String(run._id);
  if (dataset === "fuel") return fuelPlan(id, none);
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
  const entryIds = blockers.length ? [] : ((await col("finance_entries").distinct("_id", { importBatchId: id, status: "posted", reversesId: null, reversedById: null })) as string[]);
  return { reversible: blockers.length === 0, reason: blockers.length ? "Some imported records were used in VMS since." : null, trips: trips.length, advances, entries, fills: 0, blockers, keptChanges, tripIds, fillIds: [], entryIds };
}

/** A fuel batch: its fills, and their postings; a fill edited, approved or rejected since blocks the undo. */
async function fuelPlan(id: string, none: (reason: string) => Plan): Promise<Plan> {
  const fills = await col("fuel_transactions").find({ importBatchId: id, deletedAt: null }, { projection: { vehicleId: 1, filledAt: 1, litres: 1 } }).toArray();
  if (!fills.length) return none("Nothing this import created is left to undo.");
  const fillIds = fills.map((f) => f._id as string);
  const [touched, entryIds] = await Promise.all([
    col("audit_logs").distinct("entityId", { entityType: "fuel_transaction", entityId: { $in: fillIds }, action: { $ne: "fuel.recorded" } }),
    col("finance_entries").distinct("_id", { source: "fuel", sourceId: { $in: fillIds }, status: "posted", reversesId: null, reversedById: null }),
  ]);
  const used = new Set(touched.map(String));
  const blocking = fills.filter((f) => used.has(f._id as string));
  const regs = blocking.length ? new Map((await col("vehicles").find({ _id: { $in: [...new Set(blocking.map((f) => f.vehicleId as string))] } }, { projection: { registrationNumber: 1 } }).toArray()).map((v) => [v._id, v.registrationNumber as string])) : new Map();
  const blockers = blocking.map((f) => `Fill of ${Number(f.litres)} L for ${regs.get(f.vehicleId) ?? "a vehicle"} on ${(f.filledAt as Date).toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata" })} was edited, approved or rejected after the import`);
  return {
    reversible: !blockers.length,
    reason: blockers.length ? "Some imported fills were changed in VMS since: correct them on the Fuel page." : null,
    trips: 0,
    advances: 0,
    entries: entryIds.length,
    fills: fills.length,
    blockers,
    keptChanges: 0,
    tripIds: [],
    fillIds,
    entryIds: entryIds as string[],
  };
}

export async function batchDetail(actor: AuthContext, id: string): Promise<ImportBatchDetail> {
  const desk = actor.scope === "desk";
  if (actor.scope !== "tenant" && !desk) throw Errors.forbidden();
  // A desk login opens only its own imports, and never gets an undo.
  const run = found(await (desk ? sys("import_runs").findOne({ _id: id, tenantId: actor.tenantId, importedBy: actor.userId }, { projection: { results: 0, params: 0 } }) : col("import_runs").findOne({ _id: id }, { projection: { results: 0, params: 0 } })), "Import");
  const p: Plan = desk ? { reversible: false, reason: "Ask the office to undo an import.", trips: 0, advances: 0, entries: 0, fills: 0, blockers: [], keptChanges: 0, tripIds: [], fillIds: [], entryIds: [] } : await plan(run);
  const ids = [run.importedBy, run.reversedBy].filter((x): x is string => typeof x === "string");
  const users = ids.length ? await sys("users").find({ _id: { $in: ids } }, { projection: { name: 1 } }).toArray() : [];
  const name = (u: unknown) => (users.find((x) => x._id === u)?.name as string | undefined) ?? null;
  const { tripIds: _t, fillIds: _f, entryIds: _e, ...undo } = p;
  void [_t, _f, _e];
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
    const run = found(await col("import_runs").findOne({ _id: id }, { projection: { results: 0, params: 0 } }), "Import");
    const p = await plan(run);
    if (!p.reversible) throw Errors.conflict([p.reason, ...p.blockers].filter(Boolean).join(" "));
    const now = new Date();
    const why = `Import undone: ${reason}`;

    // 1) Finance postings of the batch → reversed (negated entries), never deleted.
    const reversed = await financeService.reverseMany(actor, p.entryIds, why);

    // 2) Fuel fills the batch created → withdrawn; a sensor refill they explained is open again, and
    //    a "bill without refill" raised for them is explained.
    if (p.fillIds.length) {
      // Rejected as well as withdrawn: the bill number is free again (fuel_tx_bill_uq), so the
      // corrected file can be imported.
      await col("fuel_transactions").updateMany({ _id: { $in: p.fillIds }, deletedAt: null }, { $set: { deletedAt: now, status: "rejected", rejectReason: why, updatedBy: actor.userId }, $inc: { version: 1 } });
      await col("fuel_events").updateMany({ transactionId: { $in: p.fillIds }, type: "refill", status: "matched" }, { $set: { type: "refill_without_bill", status: "open", transactionId: null } });
      await col("fuel_events").updateMany({ transactionId: { $in: p.fillIds }, type: "bill_without_refill", status: "open" }, { $set: { status: "explained", resolution: why } });
    }

    // 3) Advances and trips the batch created → withdrawn.
    await col("driver_advances").updateMany({ importBatchId: id, deletedAt: null }, { $set: { deletedAt: now, updatedBy: actor.userId, narration: why }, $inc: { version: 1 } });
    const trips = p.tripIds.length ? await col("trips").find({ _id: { $in: p.tripIds } }, { projection: { vehicleId: 1 } }).toArray() : [];
    if (p.tripIds.length) await col("trips").updateMany({ _id: { $in: p.tripIds } }, { $set: { deletedAt: now, underway: false, closeReason: why, updatedBy: actor.userId }, $inc: { version: 1 } });

    // 4) Default drivers the batch set → ended.
    await col("vehicle_driver_assignments").updateMany({ importBatchId: id, endsAt: null }, { $set: { endsAt: now, endedBy: actor.userId } });

    // 5) Vehicles and drivers the batch created → withdrawn when nothing else refers to them.
    const vehicleIds = (await col("vehicles").distinct("_id", { importBatchId: id, deletedAt: null })) as string[];
    if (vehicleIds.length) {
      const [onTrips, assigned, fuelled] = await Promise.all([
        col("trips").distinct("vehicleId", { vehicleId: { $in: vehicleIds }, deletedAt: null }),
        col("vehicle_driver_assignments").distinct("vehicleId", { vehicleId: { $in: vehicleIds }, endsAt: null }),
        col("fuel_transactions").distinct("vehicleId", { vehicleId: { $in: vehicleIds } }),
      ]);
      const used = new Set([...onTrips, ...assigned, ...fuelled].map(String));
      const free = vehicleIds.filter((v) => !used.has(v));
      if (free.length) await col("vehicles").updateMany({ _id: { $in: free } }, { $set: { deletedAt: now, updatedBy: actor.userId }, $inc: { version: 1 } });
    }
    const driverIds = (await col("drivers").distinct("_id", { importBatchId: id, deletedAt: null })) as string[];
    if (driverIds.length) {
      const [onTrips, assigned, advanced] = await Promise.all([
        col("trips").distinct("driverId", { driverId: { $in: driverIds }, deletedAt: null }),
        col("vehicle_driver_assignments").distinct("driverId", { driverId: { $in: driverIds }, endsAt: null }),
        col("driver_advances").distinct("driverId", { driverId: { $in: driverIds }, deletedAt: null }),
      ]);
      const used = new Set([...onTrips, ...assigned, ...advanced].map(String));
      const free = driverIds.filter((d) => !used.has(d));
      if (free.length) await col("drivers").updateMany({ _id: { $in: free } }, { $set: { deletedAt: now, updatedBy: actor.userId }, $inc: { version: 1 } });
    }

    // 6) Vehicles whose state came from the withdrawn trips follow their remaining trips.
    const touched = [...new Set(trips.map((t) => t.vehicleId).filter((x): x is string => typeof x === "string"))];
    if (touched.length) {
      const [states, rest] = await Promise.all([
        col("vehicles").find({ _id: { $in: touched } }, { projection: { operationalStatus: 1 } }).toArray(),
        col("trips").find({ vehicleId: { $in: touched }, deletedAt: null, status: { $in: ["assigned", "dispatched", "running", "arrived"] } }, { projection: { vehicleId: 1, underway: 1, status: 1 } }).toArray(),
      ]);
      const byNext = new Map<string, string[]>();
      for (const v of states) {
        if (v.operationalStatus === "maintenance") continue;
        const mine = rest.filter((t) => t.vehicleId === v._id);
        const next = mine.some((t) => t.underway) ? "on_trip" : mine.some((t) => t.status === "assigned") ? "assigned" : "available";
        if (next !== v.operationalStatus) byNext.set(next, [...(byNext.get(next) ?? []), v._id as string]);
      }
      for (const [next, ids] of byNext) await col("vehicles").updateMany({ _id: { $in: ids } }, { $set: { operationalStatus: next }, $inc: { version: 1 } });
    }

    await col("import_runs").updateOne({ _id: id }, { $set: { status: "reversed", reversedAt: now, reversedBy: actor.userId, reverseReason: reason, leaseUntil: null } });
    await auditService.record({ action: "data.import_reversed", entityType: "import", entityId: id, after: { reason, trips: p.trips, advances: p.advances, fills: p.fills, entries: reversed } });
  });
  return batchDetail(actor, id);
}
