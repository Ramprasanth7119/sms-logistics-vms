import "server-only";
import { defineCollection } from "@/server/core/mongo";

// Port of packages/db/src/schema/sync.ts. sync_counters and sync_change_log are registered by the
// core (core/collections.ts) because core/mongo.ts writes them for every synchronized collection.

/**
 * Offline mutations received from devices: guarantees each is applied exactly once.
 * _id = `${tenantId}:${mutationId}` (old primary key (tenant_id, mutation_id)).
 * Policy sync_mutations_owner: tenant_id = current tenant AND user_id = current user.
 * status: accepted | rejected | conflict (sync_mutations_status_ck).
 */
defineCollection("sync_mutations", {
  policy: { kind: "tenantUser" },
  defaults: () => ({ entityId: null, result: null, receivedAt: new Date() }),
  indexes: [{ key: { receivedAt: 1 }, name: "sync_mutations_received_idx" }],
});
