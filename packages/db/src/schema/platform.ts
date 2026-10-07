import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { actors, syncColumns, timestamps, tsz } from "./columns";
import { tenants, vendors } from "./identity";

/**
 * Append-only audit trail. UPDATE/DELETE are blocked by trigger and grants; each row is
 * hash-chained to the previous row of the same tenant so tampering is detectable.
 */
export const auditLogs = pgTable(
  "audit_logs",
  {
    id: uuid("id").primaryKey(),
    seq: bigint("seq", { mode: "number" }).generatedAlwaysAsIdentity(),
    tenantId: uuid("tenant_id").references(() => tenants.id),
    occurredAt: tsz("occurred_at").notNull().defaultNow(),
    actorType: text("actor_type").notNull(),
    actorId: uuid("actor_id"),
    actorName: text("actor_name"),
    action: text("action").notNull(),
    entityType: text("entity_type").notNull(),
    entityId: text("entity_id"),
    before: jsonb("before"),
    after: jsonb("after"),
    ip: text("ip"),
    userAgent: text("user_agent"),
    correlationId: text("correlation_id"),
    prevHash: text("prev_hash"),
    hash: text("hash").notNull().default(""),
  },
  (t) => [
    index("audit_logs_tenant_time_idx").on(t.tenantId, t.occurredAt),
    index("audit_logs_tenant_seq_idx").on(t.tenantId, t.seq),
    index("audit_logs_entity_idx").on(t.tenantId, t.entityType, t.entityId),
    check("audit_logs_actor_type_ck", sql`${t.actorType} in ('user', 'system', 'platform', 'anonymous')`),
  ],
);

/** Transactional outbox: domain events are written in the same transaction as the state change. */
export const eventOutbox = pgTable(
  "event_outbox",
  {
    id: uuid("id").primaryKey(),
    tenantId: uuid("tenant_id").references(() => tenants.id),
    type: text("type").notNull(),
    schemaVersion: integer("schema_version").notNull().default(1),
    aggregateType: text("aggregate_type").notNull(),
    aggregateId: text("aggregate_id").notNull(),
    vendorId: uuid("vendor_id"),
    payload: jsonb("payload").notNull(),
    actorId: uuid("actor_id"),
    correlationId: text("correlation_id"),
    causationId: text("causation_id"),
    occurredAt: tsz("occurred_at").notNull().defaultNow(),
    recordedAt: tsz("recorded_at").notNull().defaultNow(),
    publishedAt: tsz("published_at"),
    attempts: integer("attempts").notNull().default(0),
    lastError: text("last_error"),
  },
  (t) => [index("event_outbox_unpublished_idx").on(t.recordedAt).where(sql`${t.publishedAt} is null`)],
);

/** Consumer-side de-duplication for at-least-once event delivery. */
export const processedEvents = pgTable(
  "processed_events",
  {
    consumer: text("consumer").notNull(),
    eventId: uuid("event_id").notNull(),
    processedAt: tsz("processed_at").notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.consumer, t.eventId] })],
);

/** Files in object storage. Keys are tenant-scoped; downloads use short-lived signed URLs only. */
export const files = pgTable(
  "files",
  {
    id: uuid("id").primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id),
    vendorId: uuid("vendor_id"),
    ownerType: text("owner_type").notNull(),
    ownerId: uuid("owner_id").notNull(),
    storageKey: text("storage_key").notNull(),
    fileName: text("file_name").notNull(),
    contentType: text("content_type").notNull(),
    sizeBytes: bigint("size_bytes", { mode: "number" }).notNull(),
    status: text("status").notNull().default("pending"),
    ...actors,
    ...timestamps,
    ...syncColumns,
  },
  (t) => [
    unique("files_tenant_id_uq").on(t.tenantId, t.id),
    index("files_owner_idx").on(t.tenantId, t.ownerType, t.ownerId),
    foreignKey({
      name: "files_vendor_fk",
      columns: [t.tenantId, t.vendorId],
      foreignColumns: [vendors.tenantId, vendors.id],
    }),
    check("files_status_ck", sql`${t.status} in ('pending', 'uploaded', 'rejected')`),
  ],
);

/** Replay protection for mutating requests that carry an Idempotency-Key header. */
export const idempotencyKeys = pgTable(
  "idempotency_keys",
  {
    userId: uuid("user_id").notNull(),
    key: text("key").notNull(),
    tenantId: uuid("tenant_id"),
    method: text("method").notNull(),
    path: text("path").notNull(),
    requestHash: text("request_hash").notNull(),
    status: text("status").notNull().default("in_progress"),
    responseStatus: integer("response_status"),
    responseBody: jsonb("response_body"),
    createdAt: tsz("created_at").notNull().defaultNow(),
    expiresAt: tsz("expires_at").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.key] }),
    index("idempotency_keys_expiry_idx").on(t.expiresAt),
    check("idempotency_keys_status_ck", sql`${t.status} in ('in_progress', 'completed')`),
  ],
);
