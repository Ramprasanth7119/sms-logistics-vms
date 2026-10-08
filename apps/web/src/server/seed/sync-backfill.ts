import type { SeedDb } from "./db";

/**
 * Offline sync backfill (port of the backfill in migration 0009): one "upsert" change per record
 * that devices sync, so a first sync after seeding/importing receives everything. Earlier log rows
 * for the same record are replaced, so running it again does not grow the log.
 */
const ENTITIES: { table: string; entity: string; vendor: "vendorId" | "self" | "none"; wide: boolean; filter?: Record<string, unknown> }[] = [
  { table: "vendors", entity: "vendor", vendor: "self", wide: false },
  { table: "branches", entity: "branch", vendor: "none", wide: true },
  { table: "customers", entity: "customer", vendor: "none", wide: true },
  { table: "suppliers", entity: "supplier", vendor: "none", wide: true },
  { table: "vehicles", entity: "vehicle", vendor: "vendorId", wide: false },
  { table: "drivers", entity: "driver", vendor: "vendorId", wide: false },
  { table: "devices", entity: "device", vendor: "vendorId", wide: false },
  { table: "documents", entity: "document", vendor: "vendorId", wide: false, filter: { isCurrent: { $in: [1, true] } } },
  { table: "trips", entity: "trip", vendor: "vendorId", wide: false },
  { table: "fuel_transactions", entity: "fuel", vendor: "vendorId", wide: false },
];

/** `since`: only records created or changed from then on (an incremental import). */
export async function backfillSyncLog(db: SeedDb, tenantId: string, since?: Date): Promise<number> {
  let written = 0;
  for (const e of ENTITIES) {
    const rows = await db.find<{ _id: string; vendorId?: string | null }>(
      e.table,
      { tenantId, deletedAt: null, ...(e.filter ?? {}), ...(since ? { updatedAt: { $gte: since } } : {}) },
      { projection: { _id: 1, vendorId: 1 } },
    );
    if (!rows.length) continue;
    const ids = rows.map((r) => r._id);
    await db.collection("sync_change_log").deleteMany({ tenantId, entity: e.entity, entityId: { $in: ids } } as never, db.session ? { session: db.session } : {});
    const counter = await db
      .collection("sync_counters")
      .findOneAndUpdate({ _id: tenantId } as never, { $inc: { seq: rows.length } } as never, { upsert: true, returnDocument: "after", ...(db.session ? { session: db.session } : {}) });
    let seq = Number((counter as { seq: number } | null)?.seq ?? rows.length) - rows.length;
    const now = new Date();
    const logs = rows.map((r) => ({
      tenantId,
      seq: ++seq,
      entity: e.entity,
      entityId: r._id,
      op: "upsert",
      vendorId: e.vendor === "vendorId" ? (r.vendorId ?? null) : e.vendor === "self" ? r._id : null,
      tenantWide: e.wide,
      changedAt: now,
    }));
    await db.collection("sync_change_log").insertMany(logs as never[], db.session ? { session: db.session } : {});
    written += logs.length;
  }
  return written;
}
