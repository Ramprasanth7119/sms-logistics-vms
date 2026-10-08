import { z } from "zod";
import { isoDateTime, problemDetails, uuid } from "./common";

/** Record types kept on devices for offline use. */
export const SYNC_ENTITIES = ["vendor", "branch", "customer", "supplier", "vehicle", "driver", "device", "document", "trip", "fuel"] as const;
export type SyncEntity = (typeof SYNC_ENTITIES)[number];

/** Offline-capable commands. Each maps to the same service method as its REST endpoint. */
export const SYNC_COMMANDS = [
  "vehicle.update",
  "vehicle.assignDriver",
  "vehicle.unassignDriver",
  "driver.update",
  "document.create",
  "document.update",
  "document.renew",
  "trip.create",
  "trip.update",
  "trip.action",
  "trip.stop",
  "fuel.create",
] as const;
export type SyncCommand = (typeof SYNC_COMMANDS)[number];

export const syncMutation = z.object({
  /** Client-generated, globally unique: the idempotency key. */
  mutationId: uuid,
  command: z.enum(SYNC_COMMANDS),
  /** The record the command acts on (for document.create / document.renew: the new document id). */
  entityId: uuid,
  payload: z.record(z.string(), z.unknown()),
  /** When the user performed the action on the device. */
  occurredAt: isoDateTime,
});
export type SyncMutation = z.infer<typeof syncMutation>;

export const syncPushRequest = z.object({ mutations: z.array(syncMutation).min(1).max(100) });
export type SyncPushRequest = z.infer<typeof syncPushRequest>;

/**
 * accepted  – applied (or already applied earlier: idempotent replay)
 * rejected  – invalid or not permitted; will not succeed on retry
 * conflict  – the server state changed (version, state transition); the current record is returned
 * blocked   – not attempted because an earlier mutation for the same record failed in this batch
 * retryable – temporary server problem; retry later
 */
export const SYNC_RESULT_STATUSES = ["accepted", "rejected", "conflict", "blocked", "retryable"] as const;
export type SyncResultStatus = (typeof SYNC_RESULT_STATUSES)[number];

export const syncMutationResult = z.object({
  mutationId: uuid,
  status: z.enum(SYNC_RESULT_STATUSES),
  entity: z.enum(SYNC_ENTITIES).optional(),
  record: z.unknown().optional(),
  problem: problemDetails.optional(),
});
export type SyncMutationResult = z.infer<typeof syncMutationResult>;

export const syncPushResponse = z.object({ results: z.array(syncMutationResult) });
export type SyncPushResponse = z.infer<typeof syncPushResponse>;

export const syncPullQuery = z.object({
  cursor: z.coerce.number().int().min(0).default(0),
  limit: z.coerce.number().int().min(1).max(1000).default(500),
});

export const syncChange = z.object({
  entity: z.enum(SYNC_ENTITIES),
  id: uuid,
  op: z.enum(["upsert", "delete"]),
  record: z.unknown().nullable(),
});
export type SyncChange = z.infer<typeof syncChange>;

export const syncPullResponse = z.object({
  changes: z.array(syncChange),
  cursor: z.number().int(),
  hasMore: z.boolean(),
  /** Changes when the user's role or vendor scope changes: the device must discard its copy and resync. */
  scopeHash: z.string(),
  /** The cursor is older than the retained change log: discard local data and pull from 0. */
  resync: z.boolean(),
});
export type SyncPullResponse = z.infer<typeof syncPullResponse>;

export const syncStatusResponse = z.object({
  cursor: z.number().int(),
  scopeHash: z.string(),
  serverTime: isoDateTime,
});
export type SyncStatusResponse = z.infer<typeof syncStatusResponse>;
