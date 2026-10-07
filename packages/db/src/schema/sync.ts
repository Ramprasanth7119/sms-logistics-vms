import { sql } from "drizzle-orm";
import { bigint, boolean, check, index, jsonb, pgTable, primaryKey, text, uuid } from "drizzle-orm/pg-core";
import { tsz } from "./columns";
import { tenants } from "./identity";

/** Per-tenant change counter. Updated only by the sync_log() trigger function. */
export const syncCounters = pgTable("sync_counters", {
  tenantId: uuid("tenant_id")
    .primaryKey()
    .references(() => tenants.id),
  seq: bigint("seq", { mode: "number" }).notNull().default(0),
  /** Change-log rows below this sequence were removed: devices with an older cursor must resync. */
  prunedBefore: bigint("pruned_before", { mode: "number" }).notNull().default(0),
});

/**
 * Every change to a synchronized record, in commit order per tenant. Written by triggers, so no
 * code path can forget it. Clients pull rows with seq > their cursor; RLS limits rows to their scope.
 */
export const syncChangeLog = pgTable(
  "sync_change_log",
  {
    tenantId: uuid("tenant_id").notNull(),
    seq: bigint("seq", { mode: "number" }).notNull(),
    entity: text("entity").notNull(),
    entityId: uuid("entity_id").notNull(),
    op: text("op").notNull(),
    vendorId: uuid("vendor_id"),
    /** Visible to every user of the tenant (customers, suppliers, branches). */
    tenantWide: boolean("tenant_wide").notNull().default(false),
    changedAt: tsz("changed_at").notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.seq] }),
    index("sync_change_log_entity_idx").on(t.tenantId, t.entity, t.entityId),
    check("sync_change_log_op_ck", sql`${t.op} in ('upsert', 'delete')`),
  ],
);

/** Offline mutations received from devices: guarantees each is applied exactly once. */
export const syncMutations = pgTable(
  "sync_mutations",
  {
    tenantId: uuid("tenant_id").notNull(),
    mutationId: uuid("mutation_id").notNull(),
    userId: uuid("user_id").notNull(),
    command: text("command").notNull(),
    entityId: uuid("entity_id"),
    status: text("status").notNull(),
    result: jsonb("result"),
    receivedAt: tsz("received_at").notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.mutationId] }),
    check("sync_mutations_status_ck", sql`${t.status} in ('accepted', 'rejected', 'conflict')`),
  ],
);
